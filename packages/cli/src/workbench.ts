import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "playwright-core";
import { BrowserNotFoundError, BrowserSandboxError, installHint, launchBrowser } from "./browser.js";
import { CliError } from "./errors.js";

/** The width of a composed page. Wider than ~1568px, a vision model downscales the image. */
export const SHEET_WIDTH = 1568;
/** The channel difference above which two pixels of the same Chrome's renderings count as different. */
export const DIFF_TOLERANCE_SAME_CHROME = 8;
/** Looser, because a snap folder may come from another machine's fonts and anti-aliasing. */
export const DIFF_TOLERANCE_FOLDER = 48;
/** A connected group of differing pixels smaller than this is noise, not a change. */
export const DIFF_MIN_CLUSTER = 6;
export const FRAME_SIZE = { width: 1920, height: 1080 } as const;

export const SHEET_FILE_PATTERN = /^sheet-\d{2,}\.png$/;
export const DIFF_FILE_PATTERN = /^diff-\d{2,}\.png$/;

/** A separate browser that only composes and compares images; it never opens a deck. */
export interface Workbench {
  page: Page;
}

export interface GridCell {
  png: Buffer;
  label: string;
  tone?: "failed";
  /** A box in 1920x1080 coordinates drawn over the image. */
  box?: { x: number; y: number; width: number; height: number };
}

export interface ImageDiff {
  /** Pixels in clusters of at least `minCluster` that differ by more than `tolerance` in some channel. */
  differing: number;
  total: number;
  bbox: { x: number; y: number; width: number; height: number } | null;
}

/**
 * Runs `fn` with a browser of its own (not the one that renders the deck, whose scripts must not see these images).
 * Network access is blocked. The browser is always closed.
 */
export async function withWorkbench<T>(fn: (wb: Workbench) => Promise<T>): Promise<T> {
  const browser = await launchBrowser({ warn: () => {} }).catch((error) => {
    if (error instanceof BrowserNotFoundError) throw new CliError(2, `${error.message}; ${installHint()}`);
    if (error instanceof BrowserSandboxError) throw new CliError(2, error.message);
    throw error;
  });
  try {
    const context = await browser.newContext({ viewport: { width: SHEET_WIDTH, height: 1 }, deviceScaleFactor: 1 });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    return await fn({ page });
  } finally {
    await browser.close();
  }
}

const GRID_SHELL = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;background:#e9e9ec;font-family:system-ui,-apple-system,"Segoe UI",sans-serif}
.grid{display:grid;gap:8px;padding:8px;box-sizing:border-box;width:${SHEET_WIDTH}px}
.cell{background:#fff;border:3px solid #fff;border-radius:3px;min-width:0}
.cell.failed{border-color:#d92d20}
.shot{position:relative;aspect-ratio:16/9;background:#ccc;overflow:hidden}
.shot img{display:block;width:100%;height:100%}
.box{position:absolute;border:3px solid #d92d20;box-sizing:border-box;box-shadow:0 0 0 1px #fff}
.label{font-size:15px;line-height:1.3;padding:4px 6px;color:#222;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.cell.failed .label{color:#d92d20;font-weight:700}
</style></head><body><div class="grid"></div></body></html>`;

/** Lays the cells out in `columns` columns and returns the page as a PNG. Labels are text, never markup. */
export async function composeGrid(wb: Workbench, cells: readonly GridCell[], columns: number): Promise<Buffer> {
  await wb.page.setContent(GRID_SHELL);
  await wb.page.evaluate(
    async ({ items, columns, frame }) => {
      const grid = document.querySelector(".grid") as HTMLElement;
      grid.style.gridTemplateColumns = `repeat(${columns}, minmax(0, 1fr))`;
      const images: HTMLImageElement[] = [];
      for (const item of items) {
        const cell = document.createElement("div");
        cell.className = item.tone === "failed" ? "cell failed" : "cell";
        const shot = document.createElement("div");
        shot.className = "shot";
        const img = document.createElement("img");
        img.src = `data:image/png;base64,${item.png}`;
        images.push(img);
        shot.append(img);
        if (item.box) {
          const box = document.createElement("div");
          box.className = "box";
          box.style.left = `${(item.box.x / frame.width) * 100}%`;
          box.style.top = `${(item.box.y / frame.height) * 100}%`;
          box.style.width = `${(item.box.width / frame.width) * 100}%`;
          box.style.height = `${(item.box.height / frame.height) * 100}%`;
          shot.append(box);
        }
        const label = document.createElement("div");
        label.className = "label";
        label.textContent = item.tone === "failed" ? `${item.label} failed` : item.label;
        cell.append(shot, label);
        grid.append(cell);
      }
      await Promise.all(images.map((img) => img.decode()));
      await document.fonts.ready;
    },
    {
      items: cells.map((cell) => ({ png: cell.png.toString("base64"), label: cell.label, tone: cell.tone, box: cell.box })),
      columns,
      frame: FRAME_SIZE,
    },
  );
  return wb.page.screenshot({ fullPage: true, type: "png" });
}

/**
 * Compares two PNGs of the same size. Pixels whose channels (alpha included) differ by more than `tolerance` are
 * grouped by 8-neighbour connectivity; only groups of at least `minCluster` pixels count. `tolerance` has no default:
 * the caller chooses it from where the baseline came from.
 */
export async function compareImages(
  wb: Workbench,
  before: Buffer,
  after: Buffer,
  opts: { tolerance: number; minCluster?: number },
): Promise<ImageDiff> {
  return wb.page.evaluate(
    async ({ a, b, tolerance, minCluster }) => {
      const pixels = async (src: string) => {
        const bitmap = await createImageBitmap(await (await fetch(src)).blob());
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(bitmap, 0, 0);
        return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
      };
      const [x, y] = await Promise.all([pixels(a), pixels(b)]);
      if (x.width !== y.width || x.height !== y.height) throw new Error("images differ in size");
      const { width, height } = x;
      const mask = new Uint8Array(width * height);
      for (let k = 0; k < mask.length; k++) {
        const i = k * 4;
        for (let c = 0; c < 4; c++) {
          if (Math.abs(x.data[i + c]! - y.data[i + c]!) > tolerance) {
            mask[k] = 1;
            break;
          }
        }
      }
      let differing = 0;
      let minX = width;
      let minY = height;
      let maxX = -1;
      let maxY = -1;
      const stack: number[] = [];
      const members: number[] = [];
      for (let start = 0; start < mask.length; start++) {
        if (mask[start] !== 1) continue;
        mask[start] = 2;
        stack.push(start);
        members.length = 0;
        while (stack.length > 0) {
          const k = stack.pop()!;
          members.push(k);
          const px = k % width;
          const py = (k - px) / width;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = py + dy;
            if (ny < 0 || ny >= height) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = px + dx;
              if (nx < 0 || nx >= width) continue;
              const n = ny * width + nx;
              if (mask[n] === 1) {
                mask[n] = 2;
                stack.push(n);
              }
            }
          }
        }
        if (members.length < minCluster) continue;
        differing += members.length;
        for (const k of members) {
          const px = k % width;
          const py = (k - px) / width;
          if (px < minX) minX = px;
          if (px > maxX) maxX = px;
          if (py < minY) minY = py;
          if (py > maxY) maxY = py;
        }
      }
      return {
        differing,
        total: width * height,
        bbox: differing > 0 ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null,
      };
    },
    {
      a: `data:image/png;base64,${before.toString("base64")}`,
      b: `data:image/png;base64,${after.toString("base64")}`,
      tolerance: opts.tolerance,
      minCluster: opts.minCluster ?? 1,
    },
  );
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The size in a PNG's IHDR, or `null` when the buffer is not a PNG. */
export function readPngSize(buffer: Buffer): { width: number; height: number } | null {
  if (buffer.length < 24 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/** Deletes the files directly in `dir` whose names match `pattern`; a missing `dir` is empty. */
export async function clearPageFiles(dir: string, pattern: RegExp): Promise<string[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const removed: string[] = [];
  for (const entry of entries) {
    if (entry.isFile() && pattern.test(entry.name)) {
      await rm(join(dir, entry.name));
      removed.push(entry.name);
    }
  }
  return removed;
}

export function pageFileName(kind: "sheet" | "diff", n: number): string {
  return `${kind}-${String(n).padStart(2, "0")}.png`;
}
