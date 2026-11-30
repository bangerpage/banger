
/** What the estimate reads of a stop. The values come from the page, so `notes` and `frame` are not trusted to be strings. */
export interface StopTimeInput {
  frame?: unknown;
  steps: number;
  notes: unknown;
}

export type NotesUnit = "chars" | "words";

export interface LanguageEstimate {
  language: string;
  stops: number;
  steps: number;
  unit: NotesUnit;
  notesUnits: number;
  emptyNotes: number;
  minutes: number;
  range: [number, number];
  deltaMinutes?: number;
  deltaRatio?: number;
  longest: Array<{ index: number; frame?: string; seconds: number }>;
}

/** Rules of thumb, not measurements: a stop is never shorter than this, however little its notes say. */
export const STOP_FLOOR_SECONDS = 5;
export const STEP_FLOOR_SECONDS = 2;
/** The reading speed of a faster or slower speaker, as a fraction of the table's speed. */
export const SPEED_SPREAD = 0.15;
export const LONGEST_COUNT = 5;

const SPEEDS: Record<string, { unit: NotesUnit; perMinute: number }> = {
  ja: { unit: "chars", perMinute: 320 },
  zh: { unit: "chars", perMinute: 270 },
  ko: { unit: "chars", perMinute: 300 },
};
const DEFAULT_SPEED: { unit: NotesUnit; perMinute: number } = { unit: "words", perMinute: 140 };

/** The speed for a language tag, looked up by its primary subtag (`ja-JP` is `ja`); an empty or unknown tag reads as English. */
export function readingSpeed(language: string): { unit: NotesUnit; perMinute: number } {
  const primary = language.split(/[-_]/)[0].toLowerCase();
  return SPEEDS[primary] ?? DEFAULT_SPEED;
}

/** The tag comes from the page (`<html lang="en_US">`), so one `Intl` rejects falls back to English. */
function segmenterLocale(locale: string): string {
  try {
    return Intl.getCanonicalLocales(locale)[0] ?? "en";
  } catch {
    return "en";
  }
}

const URL_PATTERN = /https?:\/\/\S+/gi;

/** Counts letters and digits (`chars`) or words (`words`) in `notes`; a URL is read aloud as "the link", so it counts for nothing. */
export function countNotesUnits(notes: string, unit: NotesUnit, locale = "en"): number {
  const text = notes.replace(URL_PATTERN, " ");
  if (unit === "chars") return (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
  let words = 0;
  for (const segment of new Intl.Segmenter(segmenterLocale(locale), { granularity: "word" }).segment(text)) {
    if (segment.isWordLike) words++;
  }
  return words;
}

const tenths = (seconds: number) => Math.round(seconds / 6) / 10;

export function estimateLanguage(
  language: string,
  speedLanguage: string,
  path: readonly StopTimeInput[],
  slotMinutes?: number,
): LanguageEstimate {
  const { unit, perMinute } = readingSpeed(speedLanguage);
  const locale = speedLanguage.split(/[-_]/)[0] || "en";
  let steps = 0;
  let notesUnits = 0;
  let emptyNotes = 0;
  let floors = 0;
  const perStop: Array<{ index: number; frame?: string; seconds: number }> = [];
  path.forEach((stop, index) => {
    const notes = typeof stop.notes === "string" ? stop.notes : "";
    const units = countNotesUnits(notes, unit, locale);
    const floor = STOP_FLOOR_SECONDS + stop.steps * STEP_FLOOR_SECONDS;
    steps += stop.steps;
    notesUnits += units;
    floors += floor;
    if (notes.trim() === "") emptyNotes++;
    const seconds = floor + (units / perMinute) * 60;
    perStop.push(typeof stop.frame === "string" ? { index, frame: stop.frame, seconds } : { index, seconds });
  });
  const notesSeconds = (notesUnits / perMinute) * 60;
  const seconds = floors + notesSeconds;
  const slotSeconds = slotMinutes === undefined ? undefined : slotMinutes * 60;
  const longest = perStop
    .sort((x, y) => y.seconds - x.seconds || x.index - y.index)
    .slice(0, LONGEST_COUNT)
    .map((entry) => ({ ...entry, seconds: Math.round(entry.seconds) }));
  return {
    language,
    stops: path.length,
    steps,
    unit,
    notesUnits,
    emptyNotes,
    minutes: tenths(seconds),
    range: [tenths(floors + notesSeconds / (1 + SPEED_SPREAD)), tenths(floors + notesSeconds / (1 - SPEED_SPREAD))],
    ...(slotSeconds === undefined
      ? {}
      : {
          deltaMinutes: tenths(seconds - slotSeconds),
          deltaRatio: Math.round(((seconds - slotSeconds) / slotSeconds) * 100) / 100,
        }),
    longest,
  };
}

const FRAME_MAX = 40;

/** Under 10 minutes one decimal (`1.4`), from 10 whole minutes. */
function minutesText(minutes: number): string {
  return minutes < 10 ? minutes.toFixed(1) : String(Math.round(minutes));
}

export function formatEstimate(estimate: LanguageEstimate, slotMinutes?: number): string[] {
  const prefix = estimate.language === "" ? "" : `${estimate.language}: `;
  let head =
    `${prefix}${estimate.stops} stops (${estimate.steps} steps), notes ${estimate.notesUnits.toLocaleString("en-US")} ${estimate.unit}` +
    ` → about ${minutesText(estimate.minutes)} min (${minutesText(estimate.range[0])}-${minutesText(estimate.range[1])} min)`;
  if (slotMinutes !== undefined && estimate.deltaMinutes !== undefined && estimate.deltaRatio !== undefined) {
    const delta = estimate.deltaMinutes;
    const percent = Math.round(Math.abs(estimate.deltaRatio) * 100);
    const verdict =
      delta === 0
        ? "on the slot"
        : `${delta > 0 ? "over" : "under"} by ${minutesText(Math.abs(delta))} min (${percent}%)`;
    head += `, slot ${slotMinutes} min: ${verdict}`;
  }
  const lines = [head];
  if (estimate.emptyNotes > 0) lines.push(`  ${estimate.emptyNotes} stops have no notes: counted at the floor only`);
  if (estimate.longest.length > 0) {
    const items = estimate.longest.map((entry) => {
      const frame =
        entry.frame === undefined ? "" : ` ${JSON.stringify(Array.from(entry.frame).slice(0, FRAME_MAX).join(""))}`;
      return `#${entry.index}${frame} ${entry.seconds} s`;
    });
    lines.push(`  longest: ${items.join(", ")}`);
  }
  return lines;
}

