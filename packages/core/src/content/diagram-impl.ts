import mermaid from "mermaid";

export interface DiagramNode {
  id: string;
  el: Element;
}

export interface DiagramEdge {
  start: string;
  end: string;
  el: Element | null;
  label: Element | null;
}

export interface DiagramRender {
  svg: SVGSVGElement;
  type: string;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  viewBox: { w: number; h: number };
}

interface FlowVertex {
  id: string;
  domId: string;
}

interface FlowEdge {
  id: string;
  start: string;
  end: string;
}

interface FlowDb {
  getVertices(): Map<string, FlowVertex> | Record<string, FlowVertex>;
  getEdges(): FlowEdge[];
}

const COLOR_NAMES = ["paper", "surface", "ink", "ink-muted", "line", "line-strong"] as const;

let queue: Promise<unknown> = Promise.resolve();
let serial = 0;

/** The theme values mermaid needs, read from the computed style of `host`. */
export function themeVariablesOf(host: Element): { themeVariables: Record<string, string>; fontFamily: string; fontSize: number } {
  const style = getComputedStyle(host);
  const read = (name: string) => style.getPropertyValue(name).trim();
  const color = Object.fromEntries(
    COLOR_NAMES.map((name) => {
      const value = read(`--bang-color-${name}`);
      if (!/^#[0-9a-fA-F]{6}$/.test(value)) throw new Error(`mermaid: the theme color --bang-color-${name} is not a #RRGGBB value`);
      return [name, value];
    }),
  ) as Record<(typeof COLOR_NAMES)[number], string>;
  const fontFamily = read("--bang-font-sans");
  const fontSize = parseFloat(read("--bang-size-xs")) || 28;
  const themeVariables: Record<string, string> = {
    background: color.paper,
    secondaryColor: color.paper,
    tertiaryColor: color.paper,
    clusterBkg: color.paper,
    edgeLabelBackground: color.paper,
    mainBkg: color.surface,
    primaryColor: color.surface,
    noteBkgColor: color.surface,
    primaryTextColor: color.ink,
    secondaryTextColor: color.ink,
    tertiaryTextColor: color.ink,
    textColor: color.ink,
    nodeTextColor: color.ink,
    noteTextColor: color.ink,
    titleColor: color.ink,
    primaryBorderColor: color["line-strong"],
    nodeBorder: color["line-strong"],
    secondaryBorderColor: color.line,
    tertiaryBorderColor: color.line,
    clusterBorder: color.line,
    noteBorderColor: color.line,
    lineColor: color["ink-muted"],
    fontFamily,
    fontSize: `${fontSize}px`,
  };
  return { themeVariables, fontFamily, fontSize };
}

/** Removes what could navigate, run script or fetch from a drawn SVG. */
export function sanitizeSvg(svg: Element): void {
  for (const a of [...svg.querySelectorAll("a")]) a.replaceWith(...a.childNodes);
  for (const script of [...svg.querySelectorAll("script")]) script.remove();
  for (const el of [svg, ...svg.querySelectorAll("*")]) {
    for (const attr of [...el.attributes]) if (attr.name.toLowerCase().startsWith("on")) el.removeAttribute(attr.name);
  }
  for (const el of [...svg.querySelectorAll("image, use")]) {
    const href = el.getAttribute("href") ?? el.getAttribute("xlink:href") ?? "";
    if (href !== "" && !href.startsWith("#") && !href.startsWith("data:")) el.remove();
  }
}

function wrap(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error);
  const first = (message.split("\n")[0] ?? "").trim();
  return new Error(first.startsWith("mermaid: ") ? first : `mermaid: ${first}`);
}

/** Draws `text` with the theme of `host`. Jobs run one at a time because mermaid shares its settings and scratch elements. */
export function renderDiagram(host: Element, text: string, wantGraph: boolean): Promise<DiagramRender> {
  const job = () => draw(host, text, wantGraph);
  const run = queue.then(job, job);
  queue = run.catch(() => undefined);
  return run;
}

async function draw(host: Element, text: string, wantGraph: boolean): Promise<DiagramRender> {
  const { themeVariables, fontFamily, fontSize } = themeVariablesOf(host);
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: "strict",
    theme: "base",
    layout: "dagre",
    htmlLabels: false,
    flowchart: { htmlLabels: false },
    fontSize,
    suppressErrorRendering: true,
    fontFamily,
    themeVariables,
  } as Parameters<typeof mermaid.initialize>[0]);
  if (/@\{[\s\S]*?\bimg\s*:/i.test(text)) {
    throw new Error("mermaid: the img: shape loads an image from a URL and is not supported");
  }
  const id = `bang-diagram-${++serial}`;
  try {
    const parsed = await mermaid.parse(text);
    if (!parsed) throw new Error("mermaid: the diagram could not be parsed");
    const type = parsed.diagramType;
    let vertices: FlowVertex[] = [];
    let edges: FlowEdge[] = [];
    if (wantGraph && type.startsWith("flowchart")) {
      const db = (await mermaid.mermaidAPI.getDiagramFromText(text)).db as unknown as FlowDb;
      const raw = db.getVertices();
      vertices = raw instanceof Map ? [...raw.values()] : Object.values(raw);
      edges = db.getEdges();
    }
    const { svg: markup } = await mermaid.render(id, text);
    const template = document.createElement("template");
    template.innerHTML = markup;
    const svg = template.content.querySelector("svg");
    if (!svg) throw new Error("mermaid: no svg was drawn");
    sanitizeSvg(svg);
    const box = (svg.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
    const w = box[2] ?? 0;
    const h = box[3] ?? 0;
    svg.removeAttribute("style");
    svg.setAttribute("width", String(w));
    svg.setAttribute("height", String(h));
    const byId = new Map<string, Element>();
    for (const el of svg.querySelectorAll("[id]")) byId.set(el.id, el);
    const labels = new Map<string, Element>();
    for (const el of svg.querySelectorAll("g.label[data-id]")) labels.set(el.getAttribute("data-id") ?? "", el);
    const nodes: DiagramNode[] = [];
    for (const v of vertices) {
      const el = byId.get(`${id}-${v.domId}`);
      if (el) nodes.push({ id: v.id, el });
    }
    return {
      svg: svg as SVGSVGElement,
      type,
      nodes,
      edges: edges.map((e) => ({ start: e.start, end: e.end, el: byId.get(`${id}-${e.id}`) ?? null, label: labels.get(e.id) ?? null })),
      viewBox: { w, h },
    };
  } catch (error) {
    document.getElementById(`d${id}`)?.remove();
    document.getElementById(`i${id}`)?.remove();
    throw wrap(error);
  }
}
