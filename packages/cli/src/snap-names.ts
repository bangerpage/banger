/**
 * The file names `banger snap` writes. Kept free of browser and server imports so that the publish and preview file
 * selection can tell snap output from a user's own images without loading the capture code.
 */
export interface StopRef {
  stop: number;
  step: number;
}

/** Zero-pads to 3 digits; longer numbers keep all their digits. */
export const padIndex = (n: number) => String(n).padStart(3, "0");

export function stopFileName(stop: number, step: number): string {
  return `stop-${padIndex(stop)}-step-${padIndex(step)}.png`;
}

/** The stop and step of a file name `stopFileName` produced, or `null` for any other name (a user's own image). */
export function parseStopFile(name: string): StopRef | null {
  const match = /^stop-(\d{3,})-step-(\d{3,})\.png$/.exec(name);
  if (!match) return null;
  const ref = { stop: Number(match[1]), step: Number(match[2]) };
  return Number.isSafeInteger(ref.stop) && Number.isSafeInteger(ref.step) && stopFileName(ref.stop, ref.step) === name ? ref : null;
}

export const SHEET_FILE_PATTERN = /^sheet-\d{2,}\.png$/;
export const DIFF_FILE_PATTERN = /^diff-\d{2,}\.png$/;

export function pageFileName(kind: "sheet" | "diff", n: number): string {
  return `${kind}-${String(n).padStart(2, "0")}.png`;
}
