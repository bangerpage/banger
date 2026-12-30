import { css, html, nothing, type PropertyValues } from "lit";
import { property, state } from "lit/decorators.js";
import { repeat } from "lit/directives/repeat.js";
import { FADED_OPACITY } from "../base-style.js";
import { BangElement, defineOnce, selectorOf, textWrapStyles } from "../element.js";
import { inLanguage } from "../language.js";
import { findInFrame } from "../pen-target.js";
import {
  packRoadmapRows,
  parseRoadmapAxis,
  parseRoadmapRange,
  resolveRoadmapWindow,
  roadmapDateParts,
  roadmapHalfOrLess,
  roadmapRetains,
  roadmapSlides,
  roadmapTickInterval,
  roadmapTicks,
  UNIT_START,
  type RoadmapAxis,
  type RoadmapRange,
  type RoadmapUnit,
  type RoadmapWindow,
} from "./roadmap-model.js";
import { inRoadmapSkip, isRoadmapPart, isRoadmapStructure as isStructure } from "./roadmap-parts.js";

export { inRoadmapSkip, isRoadmapPart } from "./roadmap-parts.js";

export interface RoadmapIssue {
  el: Element;
  attr: string;
  code: string;
  message: string;
}

export interface RoadmapPlan {
  el: Element;
  label: string;
  /** The range as written, before the cut to the axis. */
  range: RoadmapRange;
  clipped: RoadmapRange;
  row: number;
  /** `from` and `to` as written, for the accessible name. */
  from: string;
  to: string;
  children: RoadmapPlan[];
}

export interface RoadmapLane {
  el: Element;
  label: string;
  plans: RoadmapPlan[];
  rows: number;
  detailRows: number;
}

export interface RoadmapPeriod {
  el: Element;
  id: string;
  label: string;
  range: RoadmapRange;
}

export interface RoadmapModel {
  axis: RoadmapAxis | null;
  lanes: RoadmapLane[];
  periods: RoadmapPeriod[];
  periodMap: Map<string, RoadmapRange>;
  /** The lanes and plans the roadmap draws in this language: only these count steps and get step marks. */
  adopted: Set<Element>;
  issues: RoadmapIssue[];
  tick: string;
  language: string;
}

const PERIOD_ID = /^[^\s/#]+$/;

function localized(el: Element, name: string, language: string): string {
  const lang = language.toLowerCase();
  const own = lang ? el.getAttribute(`${name}-${lang}`)?.trim() : "";
  return own || el.getAttribute(name)?.trim() || "";
}

/** Everything the model is built from: the structure, the attributes other than the runtime's and the steps, and the language. */
function signatureOf(roadmap: Element, language: string): { key: string; els: Element[] } {
  const els: Element[] = [];
  const parts: string[] = [language, roadmap.closest("bang-root")?.getAttribute("lang") ?? ""];
  const visit = (el: Element, depth: number) => {
    els.push(el);
    parts.push(`${depth}<${el.localName}`);
    for (const attr of el.attributes) if (!attr.name.startsWith("data-")) parts.push(`${attr.name}=${attr.value}`);
    for (const child of el.children) visit(child, depth + 1);
  };
  visit(roadmap, 0);
  return { key: parts.join("\u0000"), els };
}

const models = new WeakMap<Element, { key: string; els: Element[]; model: RoadmapModel }>();

/** The lanes, plans and periods of a roadmap in `language`, with the mistakes found; cached until the structure, an attribute or the language changes. */
export function readRoadmap(roadmap: BangRoadmap | Element, language: string): RoadmapModel {
  const { key, els } = signatureOf(roadmap, language);
  const cached = models.get(roadmap);
  // The model holds the elements to read step marks from, so an identical copy put in their place needs a new model.
  if (cached?.key === key && els.every((el, i) => el === cached.els[i])) return cached.model;
  const model = buildModel(roadmap, language);
  models.set(roadmap, { key, els, model });
  return model;
}

function buildModel(roadmap: Element, language: string): RoadmapModel {
  const issues: RoadmapIssue[] = [];
  const adopted = new Set<Element>();
  const issue = (el: Element, attr: string, code: string, text: string) =>
    issues.push({ el, attr, code, message: `${selectorOf(el)}: ${text}` });
  const axis = parseRoadmapAxis(roadmap.getAttribute("from"), roadmap.getAttribute("to"));
  if (!axis) {
    issue(
      roadmap,
      "from",
      "axis",
      "from and to must both be dates (YYYY, YYYY-MM, YYYY-MM-DD or YYYY-Qn) or both whole numbers, with from not after to; no lanes or axis are drawn",
    );
  }
  let tick = localized(roadmap, "tick", language) || "{n}";
  if (!tick.includes("{n}")) {
    issue(roadmap, "tick", "tick", 'tick has no {n}; the number is shown alone ("{n}")');
    tick = "{n}";
  }
  const model: RoadmapModel = { axis, lanes: [], periods: [], periodMap: new Map(), adopted, issues, tick, language };
  const laneEls: Element[] = [];
  const periodEls: Element[] = [];
  for (const child of roadmap.children) {
    if (!inLanguage(child)) continue;
    if (child.localName === "bang-lane") laneEls.push(child);
    else if (child.localName === "bang-period") periodEls.push(child);
    else if (child.localName === "bang-plan") issue(child, "", "parent", "a bang-plan must be inside a bang-lane; it is not drawn");
    else issue(child, "", "content", `<${child.localName}> inside a bang-roadmap is not drawn; only bang-lane and bang-period go there`);
  }
  if (!axis) return model;

  for (const el of periodEls) {
    const label = localized(el, "label", language);
    if (!label) {
      issue(el, "label", "label", "a bang-period needs a label; it is left out");
      continue;
    }
    const range = parseRoadmapRange(axis.kind, el.getAttribute("from"), el.getAttribute("to"));
    if (!range) {
      issue(el, "from", "range", `from and to must be ${unitWords(axis)} with from not after to; the period is left out`);
      continue;
    }
    if (range.start < axis.range.start || range.end > axis.range.end) {
      issue(el, "from", "outside", "the period reaches outside the roadmap's from and to; it is left out");
      continue;
    }
    const overlap = model.periods.find((p) => p.range.start < range.end && range.start < p.range.end);
    if (overlap) {
      issue(el, "from", "overlap", `the period overlaps ${selectorOf(overlap.el)}, written before it; it is left out`);
      continue;
    }
    let id = el.getAttribute("id")?.trim() ?? "";
    if (id && (!PERIOD_ID.test(id) || UNIT_START.test(id))) {
      issue(el, "id", "id", "the id of a bang-period must not start with a digit (or a sign and a digit) or hold spaces, / or #; a window cannot name it");
      id = "";
    }
    if (id && model.periodMap.has(id)) {
      issue(el, "id", "duplicate", "another bang-period of this roadmap already has this id; the period is left out");
      continue;
    }
    model.periods.push({ el, id, label, range });
    if (id) model.periodMap.set(id, range);
  }

  const clip = (r: RoadmapRange): RoadmapRange | null => {
    const start = Math.max(r.start, axis.range.start);
    const end = Math.min(r.end, axis.range.end);
    return start < end ? { start, end } : null;
  };
  const readPlan = (el: Element, parent: RoadmapPlan | null): RoadmapPlan | null => {
    const from = el.getAttribute("from")?.trim() ?? "";
    const to = el.getAttribute("to")?.trim() ?? "";
    const range = parseRoadmapRange(axis.kind, el.getAttribute("from"), el.getAttribute("to"));
    if (!range) {
      issue(el, "from", "range", `from and to must be ${unitWords(axis)} with from not after to; the plan is not drawn`);
      return null;
    }
    const clipped = clip(range);
    if (!clipped) {
      issue(el, "from", "outside", "the plan lies outside the roadmap's from and to; it is not drawn");
      return null;
    }
    if (clipped.start !== range.start || clipped.end !== range.end) {
      issue(el, "from", "clipped", "the plan reaches outside the roadmap's from and to; only the part inside is drawn");
    }
    if (parent && (range.start < parent.range.start || range.end > parent.range.end)) {
      issue(el, "from", "parent-range", "the detail reaches outside the plan it is written in; it is drawn at its own dates");
    }
    const plan: RoadmapPlan = { el, label: localized(el, "label", language), range, clipped, row: 0, from, to, children: [] };
    for (const child of el.children) {
      if (!inLanguage(child)) continue;
      if (child.localName === "bang-plan") {
        if (parent) issue(child, "", "depth", "a bang-plan inside a detail is too deep; only two levels of bang-plan are drawn");
        else {
          const detail = readPlan(child, plan);
          if (detail) plan.children.push(detail);
        }
      } else if (isStructure(child)) {
        issue(child, "", "parent", `a ${child.localName} cannot be inside a bang-plan; it is not drawn`);
      } else {
        issue(child, "", "content", `<${child.localName}> inside a bang-plan is not drawn; write the text in label`);
      }
    }
    adopted.add(el);
    return plan;
  };

  for (const el of laneEls) {
    const label = localized(el, "label", language);
    if (!label) issue(el, "label", "label", "a bang-lane needs a label; the lane is drawn without a name");
    adopted.add(el);
    const plans: RoadmapPlan[] = [];
    for (const child of el.children) {
      if (!inLanguage(child)) continue;
      if (child.localName === "bang-plan") {
        const plan = readPlan(child, null);
        if (plan) plans.push(plan);
      } else if (isStructure(child)) {
        issue(child, "", "parent", `a ${child.localName} cannot be inside a bang-lane; it is not drawn`);
      } else {
        issue(child, "", "content", `<${child.localName}> inside a bang-lane is not drawn; write plans as bang-plan`);
      }
    }
    const rows = packRoadmapRows(plans.map((p) => p.clipped));
    plans.forEach((p, i) => (p.row = rows[i]));
    const details = plans.flatMap((p) => p.children);
    const detailRows = packRoadmapRows(details.map((d) => d.clipped));
    details.forEach((d, i) => (d.row = detailRows[i]));
    model.lanes.push({
      el,
      label,
      plans,
      rows: Math.max(1, ...rows.map((r) => r + 1)),
      detailRows: details.length === 0 ? 0 : Math.max(...detailRows) + 1,
    });
  }
  return model;
}

function unitWords(axis: RoadmapAxis): string {
  return axis.kind === "date" ? "dates (YYYY, YYYY-MM, YYYY-MM-DD or YYYY-Qn)" : "whole numbers";
}

/** Mistakes in the structure, the input and the targets of every roadmap that belongs to `root`, in its current language. */
export function roadmapWarnings(root: Element): string[] {
  const out: string[] = [];
  const language = root.getAttribute("lang") ?? "";
  const own = (el: Element) => el.closest("bang-root") === root && inLanguage(el) && !inRoadmapSkip(el);
  for (const roadmap of root.querySelectorAll("bang-roadmap")) {
    if (!own(roadmap)) continue;
    for (const i of readRoadmap(roadmap, language).issues) out.push(i.message);
  }
  for (const el of root.querySelectorAll("bang-lane, bang-plan, bang-period")) {
    if (el.closest("bang-root") !== root || !inLanguage(el)) continue;
    const sel = selectorOf(el);
    if (!el.closest("bang-roadmap")) out.push(`${sel}: <${el.localName}> must be inside a bang-roadmap; it is not drawn`);
    if (el.localName === "bang-period") {
      if (el.hasAttribute("data-step")) out.push(`${sel}: data-step has no effect on a bang-period; put it on a bang-lane or bang-plan`);
      if (el.hasAttribute("data-lit")) out.push(`${sel}: data-lit has no effect on a bang-period; put it on a bang-lane or bang-plan`);
    }
  }
  const frames = [...root.querySelectorAll("bang-frame")].filter((f) => f.closest("bang-root") === root);
  for (const stop of root.querySelectorAll("bang-path > bang-stop[focus]")) {
    if (stop.closest("bang-root") !== root) continue;
    const frame = frames.find((f) => f.id === stop.getAttribute("frame"));
    const id = stop.getAttribute("focus")?.trim();
    if (!frame || !id) continue;
    const found = findInFrame(frame, id, { intoChildren: true });
    if (found.kind === "ok" && isRoadmapPart(found.el)) {
      out.push(
        `${selectorOf(stop)}: focus="${id}" names a lane, plan or period of a bang-roadmap, which the camera cannot aim at; the whole frame is shown. Give the bang-roadmap an id and focus on it instead`,
      );
    }
  }
  return out;
}

const PAD = 18;
const TICK_PAD = 16;
const TICK_PAD_END = 8;
const BAND_INSET = 5;
const BAND_H = 56;
const ROW_GAP = 8;
const EDGE = 8;
const NAME_GAP = 16;
const NAME_MAX = 0.3;
const COLORS = ["var(--bang-color-ink)", "var(--bang-color-signal-text)", "var(--bang-color-ink-muted)"];

type TopUnit = "period" | "quarter" | "year" | null;

/** Where a band sits vertically: `top` is px from the lane's top, or the row number when `rows` (the rows sharing the lane) is not 0. */
interface Vertical {
  css: string;
  top: string;
  rows: string;
}

interface TickNode {
  key: string;
  row: "top" | "bottom";
  range: RoadmapRange;
  label: string;
  shown: boolean;
  readable: boolean;
}

interface LineNode {
  key: string;
  at: number;
  /** Drawn for the upper row, a period or an end of the axis, whatever the lower row does. */
  major: boolean;
  /** Drawn with the lower row. */
  minor: boolean;
}

interface View {
  axis: RoadmapAxis;
  window: RoadmapRange;
  open: boolean;
  top: TopUnit;
  bottomShown: boolean;
  slides: boolean;
  ticks: TickNode[];
  lines: LineNode[];
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(locale: string, part: "month" | "year"): Intl.DateTimeFormat {
  const key = `${locale}\u0000${part}`;
  let f = formatters.get(key);
  if (!f) {
    const options: Intl.DateTimeFormatOptions =
      part === "month" ? { timeZone: "UTC", calendar: "gregory", month: "short" } : { timeZone: "UTC", calendar: "gregory", year: "numeric" };
    try {
      f = new Intl.DateTimeFormat(locale || "en", options);
    } catch {
      f = new Intl.DateTimeFormat("en", options);
    }
    formatters.set(key, f);
  }
  return f;
}

/**
 * A roadmap: lanes of plans on a time axis. A stop's `window` picks the part of the axis to show, and only the time axis
 * slides and stretches to it: the lane names, the text size and the rows of the plans stay, so the stops of one frame
 * can show the whole year, a quarter and the next quarter while the lanes stay put.
 *
 * `from` and `to` are the whole range, both included: dates (`2028`, `2028-03`, `2028-03-15`, `2028-Q1`) or whole numbers
 * (`1` to `12`, for weeks or sprints). Write each lane as a `bang-lane` and its plans as `bang-plan` inside it; a
 * `bang-plan` inside a plan is a detail, shown only while the window is at most half of the whole range. Plans that
 * overlap take rows of their own, kept the same in every window.
 *
 * ```html
 * <bang-frame id="plan" at="0,0">
 *   <bang-title>2028 plan</bang-title>
 *   <bang-roadmap from="2028-01" to="2028-12">
 *     <bang-lane label="Product">
 *       <bang-plan from="2028-01" to="2028-03" label="Foundation">
 *         <bang-plan from="2028-01" to="2028-02-05" label="Design"></bang-plan>
 *       </bang-plan>
 *     </bang-lane>
 *   </bang-roadmap>
 * </bang-frame>
 * <bang-path>
 *   <bang-stop frame="plan"></bang-stop>
 *   <bang-stop frame="plan" window="2028-Q1"></bang-stop>
 *   <bang-stop frame="plan" window="2028-Q2/2028-Q3"></bang-stop>
 * </bang-path>
 * ```
 *
 * The axis shows quarters and months on a date axis (years when more than 366 days are shown), and `tick` on a number
 * axis. `bang-period` children name stretches of the axis (`1` to `4`, "Decide") instead, and a stop's `window` can name
 * a period by its `id`. `data-step` and `data-lit` on a `bang-lane` or `bang-plan` reveal and fade it as on other
 * elements. Point `focus` or a `bang-pen` at the `bang-roadmap` itself, not at its lanes or plans.
 *
 * On an axis with more than about 21 years of months, or more than 256 numbers, a move between windows switches without sliding.
 *
 * @element bang-roadmap
 * @slot - `bang-lane` and `bang-period` elements.
 */
export class BangRoadmap extends BangElement {
  static styles = [
    textWrapStyles,
    css`
      :host {
        display: flex;
        flex-direction: column;
        position: relative;
        flex: 1 1 0;
        min-height: 0;
        min-width: 0;
        overflow: hidden;
        font-family: var(--bang-font-sans);
        color: var(--bang-color-ink);
        --t-dur: var(--bang-duration-slow, 400ms);
        --t-prop: var(--bang-roadmap-transition, left, width, top, height, opacity);
      }
      ul,
      li {
        display: block;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .roadmap {
        position: relative;
        display: flex;
        flex-direction: column;
        flex: 1 0 auto;
        min-height: 100%;
        --name-w: 0px;
        --lane-min: 72px;
      }
      .axis {
        flex: none;
        position: relative;
      }
      .axis-track,
      .lines {
        position: absolute;
        top: 0;
        left: calc(var(--name-w) + ${NAME_GAP}px);
        right: 0;
        overflow: hidden;
      }
      .axis-track {
        bottom: 0;
      }
      .lines {
        bottom: 0;
        pointer-events: none;
      }
      .line {
        position: absolute;
        top: 0;
        bottom: 0;
        width: 2px;
        background: var(--bang-color-line);
      }
      .tick {
        position: absolute;
        white-space: nowrap;
      }
      .tick.top {
        top: 0;
        height: 48px;
        font-size: 40px;
        line-height: 1.2;
        font-weight: 700;
      }
      .tick.bottom {
        height: 40px;
        font-size: var(--bang-size-xs);
        line-height: 1.3;
        font-weight: 500;
        color: var(--bang-color-ink-muted);
      }
      .tick .text {
        position: absolute;
        left: ${TICK_PAD}px;
        top: 0;
      }
      .off {
        opacity: 0;
        pointer-events: none;
      }
      .lanes {
        flex: 1 0 auto;
        display: flex;
        flex-direction: column;
      }
      .lane {
        display: flex;
        flex: 1 0 var(--lane-min);
        min-height: var(--lane-min);
      }
      .lane-name {
        flex: none;
        box-sizing: border-box;
        align-self: flex-start;
        width: var(--name-w);
        margin-right: ${NAME_GAP}px;
        padding-top: 14px;
        font-size: 32px;
        line-height: 1.3;
        font-weight: 700;
        overflow-wrap: anywhere;
      }
      .roadmap[data-measure] .lane-name {
        width: max-content;
        white-space: nowrap;
      }
      .track {
        position: relative;
        flex: 1 1 0;
        min-width: 0;
        overflow: hidden;
        border-top: 2px solid var(--bang-color-line);
      }
      .slot {
        position: absolute;
      }
      .band {
        position: absolute;
        inset: 0 ${BAND_INSET}px;
        box-sizing: border-box;
        border-radius: var(--bang-radius-m, 12px);
        overflow: hidden;
        font-weight: 700;
      }
      .big .band {
        background: var(--c);
        color: var(--bang-color-paper);
        font-size: 32px;
      }
      .detail .band {
        background: var(--bang-color-paper);
        border: 2px solid var(--c);
        color: var(--c);
        font-size: var(--bang-size-xs);
      }
      .band .text {
        position: absolute;
        top: 50%;
        left: ${PAD}px;
        transform: translateY(-50%);
        white-space: nowrap;
        line-height: 1.2;
      }
      /* Read out, never seen: opacity 0 also keeps it out of the size check. */
      .sr {
        position: absolute;
        width: 1px;
        height: 1px;
        opacity: 0;
        overflow: hidden;
        clip-path: inset(50%);
        white-space: nowrap;
      }
      [data-hide] {
        opacity: 0 !important;
        transition: none !important;
      }
      .hidden {
        opacity: 0;
        visibility: hidden;
      }
      .faded {
        opacity: ${FADED_OPACITY};
      }
      .slot,
      .tick,
      .line {
        transition-property: var(--t-prop);
        transition-duration: var(--t-dur);
        transition-timing-function: ease-in-out;
      }
      .text {
        transition-property: var(--bang-roadmap-transition, left);
        transition-duration: var(--t-dur);
        transition-timing-function: ease-in-out;
      }
      :host([data-bang-instant]) *,
      :host([data-bang-instant]) *::before {
        transition: none !important;
      }
      @media (prefers-reduced-motion: reduce) {
        * {
          transition: none !important;
        }
      }
    `,
  ];

  /** The first unit of the axis, included: a date (`2028`, `2028-03`, `2028-03-15`, `2028-Q1`) or a whole number. */
  @property() from?: string;

  /** The last unit of the axis, included; the same kind as `from`. */
  @property() to?: string;

  /**
   * The text of each number on a number axis, with `{n}` for the number: `tick="Week {n}"`. In a deck with `languages`,
   * write `tick-<language>` (for example `tick-en`) for each other language. Without it the number shows alone.
   */
  @property() tick?: string;

  @state() private trackWidth = 0;

  private rawWindow: string | undefined;
  private language: string | null = null;
  private drawnView: View | null = null;
  private lastLayoutWarnings: string[] = [];
  private readonly printed = new Set<string>();
  private resizes?: ResizeObserver;
  private readonly onFonts = () => this.refit();

  /** Shows `raw` (a stop's `window`) and the latest step marks; returns how the window resolved, or null when the axis is invalid. */
  applyWindow(raw: string | undefined, language: string): RoadmapWindow | null {
    this.rawWindow = raw;
    this.language = language;
    const model = readRoadmap(this, language);
    this.requestUpdate();
    return model.axis ? resolveRoadmapWindow(model.axis, raw, model.periodMap) : null;
  }

  private currentLanguage(): string {
    return this.language ?? this.closest("bang-root")?.getAttribute("lang") ?? "";
  }

  private locale(): string {
    return this.currentLanguage() || document.documentElement.lang || "en";
  }

  connectedCallback(): void {
    super.connectedCallback();
    document.fonts?.addEventListener("loadingdone", this.onFonts);
    // Lit calls firstUpdated() once, but disconnectedCallback() stopped the observer.
    if (this.hasUpdated) this.observeSize();
  }

  disconnectedCallback(): void {
    super.disconnectedCallback();
    document.fonts?.removeEventListener("loadingdone", this.onFonts);
    this.resizes?.disconnect();
    this.resizes = undefined;
  }

  /** A resize or a font load: measured values show at once, without sliding. */
  private refit(): void {
    if (!this.isConnected || !this.hasUpdated) return;
    this.setAttribute("data-bang-instant", "");
    this.fitLabels();
    this.renderRoot.querySelector(".roadmap")?.getBoundingClientRect();
    if (!this.isUpdatePending) this.removeAttribute("data-bang-instant");
  }

  private buildView(model: RoadmapModel, axis: RoadmapAxis): View {
    const window = resolveRoadmapWindow(axis, this.rawWindow, model.periodMap).range;
    const open = roadmapHalfOrLess(axis, window);
    const top: TopUnit =
      model.periods.length > 0 ? "period" : axis.kind === "date" ? (window.end - window.start <= 366 ? "quarter" : "year") : null;
    const bottomUnit: RoadmapUnit = axis.kind === "date" ? "month" : "number";
    const bottomShown = top === null || open;
    const inUse: RoadmapUnit[] = [];
    if (top === "quarter" || top === "year") inUse.push(top);
    if (bottomShown) inUse.push(bottomUnit);
    const slides = roadmapSlides(axis, window, inUse);
    const width = this.trackWidth || Math.max(1, this.clientWidth * 0.8) || 1488;
    const locale = this.locale();
    const label = (unit: RoadmapUnit, r: RoadmapRange) => {
      if (unit === "number") return model.tick.replaceAll("{n}", String(r.start));
      const p = roadmapDateParts(r.start);
      if (unit === "quarter") return `Q${Math.floor(p.month / 3) + 1}`;
      const date = new Date(r.start * 86_400_000);
      return formatter(locale, unit).format(date);
    };
    const meets = (r: RoadmapRange) => r.start < window.end && window.start < r.end;
    const ticks: TickNode[] = [];
    const lines = new Map<number, LineNode>();
    const line = (at: number, kind: "major" | "minor" | "kept") => {
      if (at < axis.range.start || at > axis.range.end) return;
      let node = lines.get(at);
      if (!node) {
        node = { key: String(at), at, major: false, minor: false };
        lines.set(at, node);
      }
      if (kind === "major") node.major = true;
      if (kind === "minor") node.minor = true;
    };
    line(axis.range.start, "major");
    line(axis.range.end, "major");
    model.periods.forEach((p, i) => {
      ticks.push({ key: `top:period:${i}`, row: "top", range: p.range, label: p.label, shown: true, readable: meets(p.range) });
      line(p.range.start, "major");
      line(p.range.end, "major");
    });
    const units: { unit: RoadmapUnit; row: "top" | "bottom"; used: boolean }[] =
      axis.kind === "date"
        ? [
            { unit: "year", row: "top", used: top === "year" },
            { unit: "quarter", row: "top", used: top === "quarter" },
            { unit: "month", row: "bottom", used: bottomShown },
          ]
        : [{ unit: "number", row: "bottom", used: bottomShown }];
    for (const { unit, row, used } of units) {
      const keep = slides && roadmapRetains(axis, unit);
      const interval = roadmapTickInterval(axis, window, unit, width);
      // While sliding, every tick of the window's interval across the whole axis is drawn, so a move between windows of
      // the same interval slides the same nodes in and out through the track clip instead of fading them.
      const selected = used ? (keep ? roadmapTicks(axis, axis.range, unit, Infinity, interval) : roadmapTicks(axis, window, unit, width)) : [];
      const byStart = new Map(selected.map((r) => [r.start, r]));
      const nodes = keep ? roadmapTicks(axis, axis.range, unit, Infinity) : selected;
      for (const node of nodes) {
        const chosen = byStart.get(node.start);
        const range = chosen ?? node;
        const shown = chosen !== undefined;
        ticks.push({
          key: `${row}:${unit}:${node.start}`,
          row,
          range,
          label: label(unit, node),
          shown,
          readable: shown && meets(range),
        });
        line(node.start, !shown ? "kept" : row === "bottom" ? "minor" : "major");
      }
    }
    return { axis, window, open, top, bottomShown, slides, ticks, lines: [...lines.values()].sort((a, b) => a.at - b.at) };
  }

  protected willUpdate(changed: PropertyValues): void {
    super.willUpdate(changed);
    const model = readRoadmap(this, this.currentLanguage());
    // A bang-root prints and reports the diagnostics of its roadmaps; one outside any root prints its own.
    if (!this.closest("bang-root")) {
      for (const i of model.issues) {
        const key = `${model.language}\u0000${i.code}\u0000${i.attr}\u0000${i.message}`;
        if (this.printed.has(key)) continue;
        this.printed.add(key);
        console.warn(`[banger] ${i.message}`);
      }
    }
    const view = model.axis ? this.buildView(model, model.axis) : null;
    const before = this.drawnView;
    // A new track width on the same window only picks other ticks; that shows at once.
    const sameWindow = !!before && !!view && before.window.start === view.window.start && before.window.end === view.window.end;
    const animate = !(changed.has("trackWidth") && sameWindow) && !!before && !!view && before.slides && view.slides && before.axis.kind === view.axis.kind;
    this.toggleAttribute("data-bang-instant", !animate);
    this.drawnView = view;
  }

  render() {
    const view = this.drawnView;
    const model = readRoadmap(this, this.currentLanguage());
    if (!view || !model.axis) return html`<div class="roadmap"></div>`;
    const { window } = view;
    const span = window.end - window.start;
    const pct = (v: number) => (100 * (v - window.start)) / span;
    const place = (r: RoadmapRange): { a: number; b: number; out: boolean } => {
      const meets = r.start < window.end && window.start < r.end;
      if (view.slides) return { a: pct(r.start), b: pct(r.end), out: !meets };
      if (!meets) return { a: 0, b: 0, out: true };
      return { a: pct(Math.max(r.start, window.start)), b: pct(Math.min(r.end, window.end)), out: false };
    };
    const hasTop = view.top !== null;
    const axisHeight = hasTop ? 100 : 48;
    const nRows = Math.max(1, ...model.lanes.map((l) => l.rows + l.detailRows));
    const minLane = EDGE * 2 + nRows * BAND_H + (nRows - 1) * ROW_GAP;
    const tick = (t: TickNode) => {
      const p = place(t.range);
      const style = `left:${p.a}%;width:${p.b - p.a}%;${t.row === "bottom" ? `top:${hasTop ? 54 : 0}px` : ""}`;
      // While sliding, a tick outside the window stays drawn: the track clip hides it, so it can slide in.
      const off = !t.shown || (p.out && !view.slides) || (t.row === "bottom" && !view.bottomShown);
      return html`<div
        class="tick ${t.row} ${off ? "off" : ""}"
        style=${style}
        data-a=${p.a}
        data-b=${p.b}
        aria-hidden=${t.readable ? nothing : "true"}
      ><span class="text">${t.label}</span></div>`;
    };
    const lineNode = (l: LineNode) => {
      const off = !(l.major || (l.minor && view.bottomShown)) || (!view.slides && (l.at < window.start || l.at > window.end));
      return html`<i class="line ${off ? "off" : ""}" style="left:${view.slides || !off ? pct(l.at) : 0}%"></i>`;
    };
    const band = (
      plan: RoadmapPlan,
      kind: "big" | "detail",
      vertical: Vertical,
      marks: { hidden: boolean; faded: boolean },
      unopened: boolean,
    ) => {
      const p = place(plan.clipped);
      const label = plan.label;
      const dates = plan.from === plan.to ? plan.from : `${plan.from} – ${plan.to}`;
      const cls = `slot ${kind}${marks.hidden || (p.out && !view.slides) ? " hidden" : ""}${unopened ? " off" : marks.faded ? " faded" : ""}`;
      return html`<span
        class=${cls}
        style="left:${p.a}%;width:${p.b - p.a}%;${vertical.css}"
        data-a=${p.a}
        data-b=${p.b}
        data-top=${vertical.top}
        data-rows=${vertical.rows}
        aria-hidden=${p.out ? "true" : nothing}
        ><span class="band"><span class="label"><span class="text" aria-hidden="true">${label}</span><span class="sr"
              >${label ? `${label}, ${dates}` : dates}</span
            ></span></span></span
      >`;
    };
    const markOf = (el: Element, parent: { hidden: boolean; faded: boolean }) => ({
      hidden: parent.hidden || el.hasAttribute("data-bang-hidden"),
      faded: parent.faded || el.hasAttribute("data-bang-faded"),
    });
    const lanes = model.lanes.map((lane, i) => {
      const color = COLORS[i % COLORS.length];
      const laneMarks = markOf(lane.el, { hidden: false, faded: false });
      const R = lane.rows;
      const fixed = (row: number): Vertical => {
        const top = EDGE + row * (BAND_H + ROW_GAP);
        return { css: `top:${top}px;height:${BAND_H}px`, top: String(top), rows: "0" };
      };
      const bigVertical = (row: number): Vertical =>
        view.open
          ? fixed(row)
          : {
              css: `top:calc(${EDGE}px + ${row} * ((100% - ${EDGE}px) / ${R}));height:calc((100% - ${EDGE}px) / ${R} - ${ROW_GAP}px)`,
              top: String(row),
              rows: String(R),
            };
      const detailVertical = (row: number) => fixed(R + row);
      const nameCls = `lane-name${laneMarks.hidden ? " hidden" : ""}${laneMarks.faded ? " faded" : ""}`;
      return html`<li class="lane" style="--c:${color}">
        <div class=${nameCls}><span class="name-text">${lane.label}</span></div>
        <div class="track" data-bang-clip>
          <ul role="list" aria-label=${lane.label || nothing}>
            ${repeat(
              lane.plans,
              (plan) => plan.el,
              (plan) => {
                // No drawn element sits inside another faded one, so each band takes the inherited fade itself, once.
                const marks = markOf(plan.el, laneMarks);
                return html`<li aria-hidden=${marks.hidden ? "true" : nothing}>
                  ${band(plan, "big", bigVertical(plan.row), marks, false)}
                  ${plan.children.length === 0
                    ? nothing
                    : html`<ul role="list">
                        ${repeat(
                          plan.children,
                          (d) => d.el,
                          (d) => {
                            const dm = markOf(d.el, marks);
                            const hide = dm.hidden || !view.open;
                            return html`<li aria-hidden=${hide ? "true" : nothing}>
                              ${band(d, "detail", detailVertical(d.row), dm, !view.open)}
                            </li>`;
                          },
                        )}
                      </ul>`}
                </li>`;
              },
            )}
          </ul>
        </div>
      </li>`;
    });
    return html`<div class="roadmap" data-floor=${minLane}>
      <div class="axis" style="height:${axisHeight}px">
        <div class="axis-track" data-bang-clip>${repeat(view.ticks, (t) => t.key, tick)}</div>
      </div>
      <div class="lines" aria-hidden="true">${repeat(view.lines, (l) => l.key, lineNode)}</div>
      <ul class="lanes" role="list">
        ${lanes}
      </ul>
    </div>`;
  }

  protected firstUpdated(): void {
    this.observeSize();
  }

  private observeSize(): void {
    if (this.resizes || !this.isConnected) return;
    const box = this.renderRoot.querySelector(".roadmap");
    if (box && typeof ResizeObserver !== "undefined") {
      this.resizes = new ResizeObserver(() => this.refit());
      this.resizes.observe(box);
      this.resizes.observe(this);
    }
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    this.fitLabels();
    if (this.hasAttribute("data-bang-instant")) {
      // Commit the arrival values with transitions off before turning them back on, so nothing animates from the old values.
      this.renderRoot.querySelector(".roadmap")?.getBoundingClientRect();
      this.removeAttribute("data-bang-instant");
    }
  }

  /**
   * Measures the lane names and the labels on the current layout: sizes the name column, picks the ticks for the track
   * width, and hides each label that does not fit. Uses the last window, steps and language drawn.
   */
  fitLabels(): void {
    const box = this.renderRoot.querySelector<HTMLElement>(".roadmap");
    const view = this.drawnView;
    const warnings: string[] = [];
    this.lastLayoutWarnings = warnings;
    if (!box || !view) return;
    const model = readRoadmap(this, this.currentLanguage());

    const names = [...box.querySelectorAll<HTMLElement>(".lane-name")];
    box.setAttribute("data-measure", "");
    const widest = Math.max(0, ...names.map((n) => n.offsetWidth));
    box.removeAttribute("data-measure");
    const nameW = Math.min(Math.ceil(widest) + 1, Math.floor(this.clientWidth * NAME_MAX));
    if (box.style.getPropertyValue("--name-w") !== `${nameW}px`) box.style.setProperty("--name-w", `${nameW}px`);

    const axisTrack = box.querySelector<HTMLElement>(".axis-track");
    const trackW = axisTrack?.clientWidth ?? 0;
    if (trackW > 0 && trackW !== this.trackWidth) {
      // A new width picks new ticks; the next render draws them without sliding.
      this.trackWidth = trackW;
    }

    const floor = Number(box.dataset.floor) || 0;
    const tallest = Math.max(0, ...names.map((n) => n.offsetHeight));
    const laneMin = `${Math.ceil(Math.max(floor, tallest + EDGE))}px`;
    if (box.style.getPropertyValue("--lane-min") !== laneMin) box.style.setProperty("--lane-min", laneMin);

    const width = trackW;
    const fit = (el: HTMLElement, startPad: number, endPad: number, inset: number): { fits: boolean; need: number; whole: boolean } => {
      const a = (Number(el.dataset.a) / 100) * width + inset;
      const b = (Number(el.dataset.b) / 100) * width - inset;
      let left = Math.max(a, 0);
      let right = Math.min(b, width);
      const whole = a >= -0.5 && b <= width + 0.5;
      if (right <= left) {
        left = a;
        right = b;
      }
      const text = el.querySelector<HTMLElement>(".text");
      if (!text) return { fits: true, need: 0, whole };
      text.style.left = `${left - a + startPad}px`;
      const need = text.scrollWidth - (right - left - startPad - endPad);
      const fits = need <= 0.5;
      text.toggleAttribute("data-hide", !fits);
      return { fits, need, whole };
    };
    for (const t of box.querySelectorAll<HTMLElement>(".tick")) fit(t, TICK_PAD, TICK_PAD_END, 0);

    const lanes = [...box.querySelectorAll<HTMLElement>(".lane")];
    const limit = this.clientHeight;
    const laneEls = model.lanes;
    let cutLane = -1;
    lanes.forEach((laneEl, i) => {
      const bottom = laneEl.offsetTop + laneEl.offsetHeight;
      if (cutLane < 0 && bottom > limit + 0.5) cutLane = i;
      const below = laneEl.offsetTop + 2 + EDGE >= limit - 0.5;
      if (below || laneEls[i]?.el.hasAttribute("data-bang-hidden")) laneEl.setAttribute("aria-hidden", "true");
      else laneEl.removeAttribute("aria-hidden");
    });
    if (cutLane >= 0 && laneEls[cutLane]) {
      const over = Math.ceil(box.offsetHeight - limit);
      warnings.push(
        `${selectorOf(laneEls[cutLane].el)}: the roadmap needs ${over}px more height than it has, so this lane and the ones below are cut off; give the roadmap more room or use fewer lanes or rows`,
      );
    }

    const slots = [...box.querySelectorAll<HTMLElement>(".slot")];
    const planEls = laneEls.flatMap((l) => l.plans.flatMap((p) => [p, ...p.children]));
    const byLane = laneEls.flatMap((l, li) => l.plans.flatMap((p) => [li, ...p.children.map(() => li)]));
    slots.forEach((slot, i) => {
      const result = fit(slot, PAD, PAD, BAND_INSET);
      const laneEl = lanes[byLane[i] ?? -1];
      const labelEl = slot.querySelector<HTMLElement>(".label");
      let cut = false;
      if (laneEl && labelEl) {
        const rows = Number(slot.dataset.rows);
        const row = Number(slot.dataset.top);
        const top = laneEl.offsetTop + 2 + (rows > 0 ? EDGE + row * ((laneEl.offsetHeight - 2 - EDGE) / rows) : row);
        cut = top >= limit - 0.5;
        if (cut) labelEl.setAttribute("aria-hidden", "true");
        else labelEl.removeAttribute("aria-hidden");
        if (cut) labelEl.querySelector(".text")?.setAttribute("data-hide", "");
      }
      const shown = !slot.classList.contains("hidden") && !slot.classList.contains("off");
      const plan = planEls[i];
      if (plan && plan.label && shown && !cut && result.whole && !result.fits) {
        warnings.push(
          `${selectorOf(plan.el)}: the label does not fit in its band by ${Math.ceil(result.need)}px, so it is hidden; shorten the label or show a narrower window`,
        );
      }
    });
  }

  /** What `fitLabels` found on the last layout: labels cut in bands that are wholly shown, and a roadmap too tall for its space. */
  layoutWarnings(): string[] {
    return [...this.lastLayoutWarnings];
  }
}

/**
 * One lane of a `bang-roadmap`: its name on the left and its plans as `bang-plan` children. Lanes keep their order and
 * their height in every window.
 *
 * @element bang-lane
 * @slot - `bang-plan` elements.
 */
export class BangLane extends BangElement {
  static styles = css`
    :host {
      display: none;
    }
  `;

  /**
   * The lane's name, shown in the column on the left. In a deck with `languages`, write `label-<language>` (for example
   * `label-en`) for each other language; a language without one shows `label`.
   */
  @property() label?: string;

  render() {
    return nothing;
  }
}

/**
 * A plan in a `bang-lane`: a band from `from` to `to`, both included. A `bang-plan` inside a plan is a detail, drawn
 * as a thinner band under the plans only while the window is at most half of the whole range. Deeper plans are not drawn.
 *
 * @element bang-plan
 * @slot - Detail `bang-plan` elements.
 */
export class BangPlan extends BangElement {
  static styles = css`
    :host {
      display: none;
    }
  `;

  /** The first unit of the plan, included, in the axis's kind (a date or a whole number). */
  @property() from?: string;

  /** The last unit of the plan, included. */
  @property() to?: string;

  /**
   * The text in the band; a label that does not fit is hidden and still read out. In a deck with `languages`, write
   * `label-<language>` for each other language.
   */
  @property() label?: string;

  render() {
    return nothing;
  }
}

/**
 * A named stretch of a `bang-roadmap`'s axis, such as a phase of weeks 1 to 4. Periods replace the automatic upper ticks
 * with their labels, may have different lengths and gaps between them, and a stop's `window` can name one by its `id`.
 * The `id` must not start with a digit (or with `-` or `+` and a digit) and must not hold spaces, `/` or `#`.
 *
 * @element bang-period
 */
export class BangPeriod extends BangElement {
  static styles = css`
    :host {
      display: none;
    }
  `;

  /** The first unit of the period, included. */
  @property() from?: string;

  /** The last unit of the period, included. */
  @property() to?: string;

  /** The period's name, shown above the axis. In a deck with `languages`, write `label-<language>` for each other language. */
  @property() label?: string;

  render() {
    return nothing;
  }
}

defineOnce("bang-roadmap", BangRoadmap);
defineOnce("bang-lane", BangLane);
defineOnce("bang-plan", BangPlan);
defineOnce("bang-period", BangPeriod);
